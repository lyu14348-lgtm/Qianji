import { t, getLanguage } from "./i18n";
let activeUser: string | null = null;
let accountEpoch = 0;
export function getAccountEpoch() {
  return accountEpoch;
}
export function getApiUser() {
  return activeUser;
}
export function setApiUser(userId: string | null) {
  if (activeUser !== userId) accountEpoch++;
  activeUser = userId;
}
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  options?: Pick<RequestInit, "cache" | "signal" | "redirect">,
): Promise<T> {
  const user = activeUser;
  let res: Response;
  try {
    res = await fetch("/api" + path, {
      ...options,
      method,
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-TB-Request": "1",
        ...(activeUser && path !== "/state" ? { "X-TB-User": activeUser } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    if (options?.signal?.aborted) throw err;
    throw new ApiError(t("暂时无法连接，请检查网络后重试。"), 0);
  }
  if (res.status === 401 && user && activeUser === user && path !== "/state") {
    window.dispatchEvent(new Event("three-body:check-session"));
  }
  const data = await res.json().catch((err: unknown) => {
    if (options?.signal?.aborted) throw err;
    throw new ApiError(t("暂时无法获取结果，请稍后刷新。"), res.status);
  });
  if (!res.ok) {
    let message = t(data.error || "连接失败");
    if (getLanguage() === "en" && /[\u3400-\u9fff]/.test(message))
      message =
        res.status === 403
          ? "You do not have permission for this action."
          : res.status === 409
            ? "This item changed. Refresh it and try again."
            : res.status === 429
              ? "Too many attempts. Please try again later."
              : res.status >= 500
                ? "The service could not complete this request. Please try again later."
                : "Check the entered details and try again.";
    throw new ApiError(message, res.status);
  }
  return data;
}
export const storage = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  },
  put(key: string, value: unknown) {
    localStorage.setItem(key, JSON.stringify(value));
  },
  remove(key: string) {
    localStorage.removeItem(key);
  },
};
