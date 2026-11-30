import { describe, expect, it } from "vitest";
import { authErrorMessage, describeError, isNetworkError } from "./messages";

describe("authErrorMessage", () => {
  it("turns known error codes into readable messages", () => {
    expect(authErrorMessage({ code: "invalid_credentials", message: "Invalid login credentials" })).toBe(
      "Access code not recognized.",
    );
    expect(authErrorMessage({ code: "over_request_rate_limit", status: 429, message: "x" })).toBe(
      "Too many attempts. Wait a little and try again.",
    );
  });

  it("recognizes a network error", () => {
    const fetchFailure = Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", status: 0 });
    expect(authErrorMessage(fetchFailure)).toBe("Could not reach the server. Check your internet connection.");
    expect(isNetworkError(new TypeError("fetch failed"))).toBe(true);
    expect(isNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(isNetworkError({ message: "TypeError: Failed to fetch" })).toBe(true);
    expect(isNetworkError({ code: "42501", message: "permission denied" })).toBe(false);
  });

  it("shows the original message for an unknown error", () => {
    expect(authErrorMessage({ code: "odd", message: "Unexpected state" })).toBe("The action could not be completed: Unexpected state");
    expect(authErrorMessage("plain text")).toBe("The action could not be completed: plain text");
    expect(authErrorMessage(null)).toBe("The action could not be completed.");
  });
});

describe("describeError", () => {
  it("describes data and file errors", () => {
    expect(describeError(new TypeError("Failed to fetch"))).toBe("Could not reach the server. Check your internet connection.");
    expect(describeError({ code: "42501", message: "permission denied for table observations" })).toBe(
      "You do not have permission for this action.",
    );
    expect(describeError({ message: "new row violates row-level security policy", statusCode: "403" })).toBe(
      "You do not have permission for this action.",
    );
    expect(describeError({ message: "JWT expired", code: "PGRST301" })).toBe("Your session has expired. Sign in again.");
    expect(describeError({ statusCode: "413", message: "The object exceeded the maximum allowed size" })).toBe(
      "The file is larger than the server accepts.",
    );
    expect(describeError("Observation not found on this computer.")).toBe("Observation not found on this computer.");
    expect(describeError(new Error("other"))).toBe("other");
    expect(describeError(undefined)).toBe("Unknown error.");
  });
});
