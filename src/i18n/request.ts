import { cookies, headers } from "next/headers"
import { getRequestConfig } from "next-intl/server"
import { resolveLocale } from "@/lib/locale"

// Converts dot-separated flat locale keys into the nested object expected by next-intl.
function nestMessages(messages: Record<string, string>): Record<string, unknown> {
  const result: Record<string, unknown> = {}

  for (const [key, message] of Object.entries(messages)) {
    const parts = key.split(".")
    let target = result

    for (const part of parts.slice(0, -1)) {
      target[part] ??= {}
      target = target[part] as Record<string, unknown>
    }

    target[parts[parts.length - 1]] = message
  }

  return result
}

export default getRequestConfig(async () => {
  let acceptLanguage: string | null = null
  let cookieLocale: string | null = null

  try {
    const [headerStore, cookieStore] = await Promise.all([headers(), cookies()])
    acceptLanguage = headerStore.get("accept-language")
    cookieLocale = cookieStore.get("NEXT_LOCALE")?.value ?? null
  } catch {
    // Static or build-time evaluation falls back cleanly to the default locale.
  }

  const locale = resolveLocale(acceptLanguage, cookieLocale)
  const flatMessages =
    locale === "zh"
      ? (await import("../../locales/web/zh.json")).default
      : (await import("../../locales/web/en.json")).default

  return {
    locale,
    messages: nestMessages(flatMessages),
  }
})
