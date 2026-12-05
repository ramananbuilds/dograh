import { describe, expect, it } from "vitest";

import {
    formatBillingMoney,
    formatRoundingPolicy,
    normalizeBillingCurrency,
} from "@/lib/billingDisplay";

describe("formatBillingMoney", () => {
    it("defaults to INR", () => {
        expect(normalizeBillingCurrency(undefined)).toBe("INR");
        expect(formatBillingMoney(1.5)).toBe("₹1.50");
        expect(formatBillingMoney(0.15, undefined, 4, 4)).toBe("₹0.1500");
    });

    it("supports explicit USD formatting", () => {
        expect(formatBillingMoney(1.5, "USD")).toBe("$1.50");
        expect(formatBillingMoney(0.15, "usd", 4, 4)).toBe("$0.1500");
    });
});

describe("formatRoundingPolicy", () => {
    it.each([
        ["ceil_minute", "Rounded up to whole minutes per call."],
        ["ceil_1_minute", "Rounded up to whole minutes per call."],
        ["ceil_15_seconds", "Rounded up in 15-second increments per call."],
        ["ceil_30_second", "Rounded up in 30-second increments per call."],
        ["ceil_2_minutes", "Rounded up in 2-minute increments per call."],
        ["none", "Billed using exact measured usage."],
        ["custom_contract", "Billing policy: custom contract."],
        ["", "Billing policy details are unavailable."],
    ])("formats %s", (policy, expected) => {
        expect(formatRoundingPolicy(policy)).toBe(expected);
    });
});
