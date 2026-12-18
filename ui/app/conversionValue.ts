import type { HeatMetricConfig } from "./types";

export interface ConversionValueEstimate {
  amount: number;
  currency: string;
}

export function estimateObservedConversionValue(convertedSessions: number, metric: Pick<HeatMetricConfig, "averageOrderValue" | "averageOrderValueCurrency">): ConversionValueEstimate | undefined {
  const averageOrderValue = metric.averageOrderValue;
  const currency = metric.averageOrderValueCurrency?.trim().toUpperCase();
  if (!Number.isFinite(convertedSessions) || convertedSessions < 0
    || averageOrderValue === undefined || !Number.isFinite(averageOrderValue) || averageOrderValue <= 0
    || !currency || !/^[A-Z]{3}$/.test(currency)) return undefined;
  const amount = convertedSessions * averageOrderValue;
  return Number.isFinite(amount) ? { amount, currency } : undefined;
}

export function estimateCohortLostRevenue(affectedSessions: number, affectedConverted: number, baselineSessions: number, baselineConverted: number, metric: Pick<HeatMetricConfig, "averageOrderValue" | "averageOrderValueCurrency">): { lostConversions: number; value: ConversionValueEstimate } | undefined {
  if (!Number.isFinite(affectedSessions) || affectedSessions <= 0
    || !Number.isFinite(affectedConverted) || affectedConverted < 0 || affectedConverted > affectedSessions
    || !Number.isFinite(baselineSessions) || baselineSessions <= 0
    || !Number.isFinite(baselineConverted) || baselineConverted < 0 || baselineConverted > baselineSessions) return undefined;
  const conversionRateGap = baselineConverted / baselineSessions - affectedConverted / affectedSessions;
  if (conversionRateGap <= 0) return undefined;
  const lostConversions = conversionRateGap * affectedSessions;
  const value = estimateObservedConversionValue(lostConversions, metric);
  return value ? { lostConversions, value } : undefined;
}

export function formatConversionValueEstimate(value: ConversionValueEstimate): string {
  const formatted = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: value.currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value.amount);
  return `${formatted} ${value.currency}`;
}

export function formatObservedConversionValue(value: ConversionValueEstimate): string {
  return formatConversionValueEstimate(value);
}
