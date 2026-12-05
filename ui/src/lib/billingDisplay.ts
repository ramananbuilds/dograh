export type BillingCurrency = "INR" | "USD" | string;

export const DEFAULT_BILLING_CURRENCY: BillingCurrency = "INR";

export function normalizeBillingCurrency(currency?: string | null): string {
    const trimmed = currency?.trim().toUpperCase();
    return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_BILLING_CURRENCY;
}

export function getBillingLocale(currency?: string | null): string {
    return normalizeBillingCurrency(currency) === "INR" ? "en-IN" : "en-US";
}

export function formatBillingMoney(
    value: number | null | undefined,
    currency?: string | null,
    minimumFractionDigits = 2,
    maximumFractionDigits = minimumFractionDigits,
): string {
    const code = normalizeBillingCurrency(currency);
    return (value ?? 0).toLocaleString(getBillingLocale(code), {
        style: "currency",
        currency: code,
        minimumFractionDigits,
        maximumFractionDigits,
    });
}

export function formatRoundingPolicy(roundingPolicy: string): string {
    const normalizedPolicy = roundingPolicy.trim().toLowerCase();
    if (!normalizedPolicy) {
        return "Billing policy details are unavailable.";
    }
    if (normalizedPolicy === "ceil_minute" || normalizedPolicy === "ceil_1_minute") {
        return "Rounded up to whole minutes per call.";
    }
    if (normalizedPolicy === "none") {
        return "Billed using exact measured usage.";
    }

    const secondsMatch = normalizedPolicy.match(/^ceil_(\d+)_seconds?$/);
    if (secondsMatch) {
        return `Rounded up in ${Number(secondsMatch[1])}-second increments per call.`;
    }

    const minutesMatch = normalizedPolicy.match(/^ceil_(\d+)_minutes?$/);
    if (minutesMatch) {
        return `Rounded up in ${Number(minutesMatch[1])}-minute increments per call.`;
    }

    return `Billing policy: ${roundingPolicy.replaceAll("_", " ")}.`;
}
