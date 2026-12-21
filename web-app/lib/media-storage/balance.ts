/**
 * Balance states for the SSS connector. "Every org must register + prepay
 * before recording": anything other than `funded` blocks recording in the UI
 * copy.
 */
export type BalanceState =
  | "unregistered"
  | "unavailable"
  | "zero"
  | "funded";

export interface BalanceView {
  state: BalanceState;
  /** Short headline for the status pill. */
  label: string;
  /** Plain-words explanation shown under the pill. */
  message: string;
  /** True when the org can record proof media. */
  canRecord: boolean;
}

export function describeBalance(input: {
  configured: boolean;
  /** null = could not be fetched (Account Center unreachable / token rejected). */
  balanceCredits: number | null;
  balanceDollars?: number | null;
}): BalanceView {
  if (!input.configured) {
    return {
      state: "unregistered",
      label: "Not registered",
      message:
        "Register this organization and prepay a balance before recording. Proof capture stays off until then.",
      canRecord: false,
    };
  }
  if (input.balanceCredits === null) {
    return {
      state: "unavailable",
      label: "Balance unavailable",
      message:
        "Registered, but the balance could not be loaded. Check again shortly.",
      canRecord: false,
    };
  }
  if (input.balanceCredits <= 0) {
    return {
      state: "zero",
      label: "Zero balance",
      message:
        "No prepaid balance. Top up before recording or new uploads will be refused.",
      canRecord: false,
    };
  }
  const dollars =
    typeof input.balanceDollars === "number"
      ? ` ($${input.balanceDollars.toFixed(2)})`
      : "";
  return {
    state: "funded",
    label: "Funded",
    message: `${input.balanceCredits.toLocaleString("en-US")} credits${dollars} available.`,
    canRecord: true,
  };
}
