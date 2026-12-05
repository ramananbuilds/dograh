import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"

import { getAuthUserApiV1UserAuthUserGet } from "@/client/sdk.gen";
import { getWorkflowCountApiV1WorkflowCountGet } from "@/client/sdk.gen";
import { impersonateApiV1SuperuserImpersonatePost } from "@/client/sdk.gen";
import { detailFromError } from "@/lib/apiError";
import { isAdminRole, isOrgRole } from "@/lib/auth/roleValues";
import { isStaffRole, staffLandingUrl } from "@/lib/auth/roleValues";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function getRandomId() {
  return Math.floor(Math.random() * 10_000);
}

export function getNextNodeId(existingNodes: { id: string }[]): string {
  const numericIds = existingNodes
    .map(node => parseInt(node.id, 10))
    .filter(id => !isNaN(id));

  const maxId = numericIds.length > 0 ? Math.max(...numericIds) : 0;
  return String(maxId + 1);
}

export function debounce<T extends (...args: unknown[]) => unknown>(func: T, wait: number): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout | null = null;

  return function (...args: Parameters<T>) {
    if (timeout) {
      clearTimeout(timeout);
    }

    timeout = setTimeout(() => {
      func(...args);
    }, wait);
  };
}

export async function getRedirectUrl(token: string, permissions: { id: string }[] = []) {
  try {
    const authUser = await getAuthUserApiV1UserAuthUserGet({
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const data = authUser.data;
    if (!data) {
      // No identity means no basis to route on. Fall through to the workflow
      // check rather than guessing at a role.
      return await workflowLandingUrl(token);
    }

    // 1. Platform staff. `staff_role` is the RBAC-1 axis and is orthogonal to
    //    both `is_superuser` and the org role: a superuser with no staff row
    //    reads as `superadmin` (the backend applies the same fallback), and a
    //    support or billing clerk is staff without being a superuser.
    const staffRole = isStaffRole(data.staff_role) ? data.staff_role : null;
    if (staffRole) {
      return staffLandingUrl(staffRole);
    }

    // 2. Superusers predate the staff table and have no row: keep sending them
    //    to the platform surface they already know.
    if (data.is_superuser) {
      return "/superadmin";
    }

    // 3. Client workspaces and client roles. A member or viewer — or ANY
    //    non-staff user inside a client-portal workspace (even the client's own
    //    org owner) — belongs in `/client`, never in `/workflow`.
    const isClientOrg = Boolean((data as { is_client_org?: unknown }).is_client_org);
    const orgRole = isOrgRole(data.role) ? data.role : null;
    if (isClientOrg || (orgRole && !isAdminRole(orgRole))) {
      return "/client";
    }

    // 4. Organization admin (the owner of their own org, on a deployment where
    //    they are also the operator): the agent list.
    const hasAdminPermission =
      permissions.some(p => p.id === 'admin') || isAdminRole(orgRole);
    if (!hasAdminPermission) {
      return "/client";
    }

    return await workflowLandingUrl(token);
  } catch (error) {
    console.error("[getRedirectUrl] Failed to fetch auth user:", error);
    // Re-throw the error so the caller can handle it
    throw error;
  }
}

/** Where an organization's own admin lands: their agents, or a blank one. */
async function workflowLandingUrl(token: string): Promise<string> {
  try {
    const countResponse = await getWorkflowCountApiV1WorkflowCountGet({
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    return countResponse.data && countResponse.data.active > 0
      ? "/workflow"
      : "/workflow/create";
  } catch (error) {
    console.error('[getRedirectUrl] Error checking workflows:', error);
    // If we can't check workflows, default to /workflow/create
    return "/workflow/create";
  }
}


/**
 * Centralised impersonation logic to avoid code duplication between pages.
 *
 * It performs the super-admin impersonate request, sends the Stack tokens to
 * the target-domain helper route, and optionally redirects the browser to the
 * supplied path.
 */
export async function impersonateAsSuperadmin(params: {
  accessToken: string;
  userId?: number;
  providerUserId?: string;
  email?: string;
  redirectPath?: string;
  /** Destination deployment. Must use the same Stack Auth project as the admin. */
  appUrl?: string;
  /**
   * If true the browser opens the impersonated session in a **new tab**
   * (via `window.open`). Defaults to `false` which navigates in the current tab.
   */
  openInNewTab?: boolean;
}): Promise<void> {
  const {
    accessToken: adminAccessToken,
    userId,
    providerUserId,
    email,
    redirectPath,
    appUrl,
    openInNewTab = false,
  } = params;
  const targetWindow = openInNewTab ? window.open('', '_blank') : null;
  if (targetWindow) {
    targetWindow.opener = null;
  }
  if (openInNewTab && !targetWindow) {
    throw new Error('Unable to open impersonation tab. Please allow pop-ups and try again.');
  }

  // Build request body depending on which identifier we have.
  const body: Record<string, unknown> = {};
  if (userId !== undefined) {
    body.user_id = userId;
  }
  if (providerUserId !== undefined) {
    body.provider_user_id = providerUserId;
  }
  if (email !== undefined) {
    body.email = email;
  }

  if (Object.keys(body).length === 0) {
    targetWindow?.close();
    throw new Error('Either userId, providerUserId, or email must be provided');
  }

  let resp: Awaited<ReturnType<typeof impersonateApiV1SuperuserImpersonatePost>>;
  try {
    resp = await impersonateApiV1SuperuserImpersonatePost({
      body,
      headers: {
        Authorization: `Bearer ${adminAccessToken}`,
      },
    });
  } catch (error) {
    targetWindow?.close();
    throw error;
  }

  if (resp.error) {
    targetWindow?.close();
    throw new Error(detailFromError(resp.error, 'Failed to impersonate user'));
  }

  const refreshToken = resp.data?.refresh_token;
  if (!refreshToken) {
    targetWindow?.close();
    throw new Error('No refresh token returned from impersonate');
  }

  // ---------------------------------------------------------------------------------
  // Instead of setting the cookie here (which would also affect the superadmin
  // sub-domain), redirect the browser to the dedicated impersonation helper route
  // (served from the target sub-domain, e.g. app.dograh.com). The route will set the
  // cookie for the *current* sub-domain only and then forward the user to the final
  // destination.
  // ---------------------------------------------------------------------------------

  // An explicitly selected deployment takes priority over NEXT_PUBLIC_APP_URL.
  // Preserve the current origin fallback for local and staging deployments.
  const appBaseUrl = appUrl || process.env.NEXT_PUBLIC_APP_URL || window.location.origin;

  const finalRedirect = redirectPath ?? '/workflow';

  // Build the redirect URL to the helper route, passing along the refresh token and
  // the final destination.
  const impersonateUrl = new URL('/impersonate', appBaseUrl);
  impersonateUrl.searchParams.set('refresh_token', refreshToken);
  impersonateUrl.searchParams.set('redirect_path', finalRedirect);

  if (openInNewTab) {
    if (!targetWindow) {
      throw new Error('Unable to open impersonation tab. Please allow pop-ups and try again.');
    }
    targetWindow.location.href = impersonateUrl.toString();
  } else {
    window.location.href = impersonateUrl.toString();
  }
}
