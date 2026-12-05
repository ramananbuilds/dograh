from pydantic import BaseModel, EmailStr, field_validator


class SignupRequest(BaseModel):
    email: EmailStr
    password: str
    name: str | None = None

    @field_validator("password")
    @classmethod
    def password_min_length(cls, v: str) -> str:
        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters")
        return v


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class UserResponse(BaseModel):
    id: int
    email: str | None
    name: str | None = None
    organization_id: int | None = None
    provider_id: str | None = None
    # Role in the selected organization (api.services.auth.roles.OrgRole), or
    # null when the user has no organization. The UI stores this in the session
    # cookie so middleware can gate admin routes without a backend round-trip;
    # the API re-checks it on every request, so a stale cookie is a UX issue,
    # never an authorization one.
    role: str | None = None
    # Platform staff role (api.services.auth.staff_roles.StaffRole), or null for
    # a client user. Orthogonal to `role`: `role` is what this user may do
    # inside one organization, `staff_role` is which parts of the platform they
    # may touch. The UI routes staff to the admin surface on this value.
    staff_role: str | None = None
    # True when the selected organization is a client-portal workspace (has an
    # organization_provisioning record). Keeps client org owners/admins inside
    # the /client portal rather than the operator shell.
    is_client_org: bool = False


class AuthResponse(BaseModel):
    token: str
    user: UserResponse
