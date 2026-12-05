export type SupportedLocale = "en" | "zh"

function normalizeLocaleTag(tag?: string | null): SupportedLocale | null {
  if (!tag) return null
  const normalized = tag.trim().toLowerCase()
  if (normalized === "zh" || normalized.startsWith("zh-") || normalized.startsWith("zh_")) {
    return "zh"
  }
  if (normalized === "en" || normalized.startsWith("en-") || normalized.startsWith("en_")) {
    return "en"
  }
  return null
}

/**
 * Resolves UI and API locale ("en" or "zh") from an optional explicit cookie override
 * followed by weighted Accept-Language negotiation, defaulting to "en".
 */
function resolveLocale(acceptLanguage?: string | null, cookieLocale?: string | null): SupportedLocale {
  const fromCookie = normalizeLocaleTag(cookieLocale)
  if (fromCookie) {
    return fromCookie
  }

  if (!acceptLanguage) {
    return "en"
  }

  const candidates = acceptLanguage
    .split(",")
    .map((entry, index) => {
      const [rawTag, ...params] = entry.trim().split(";")
      let q = 1
      for (const param of params) {
        const match = param.trim().match(/^q=([0-9.]+)$/i)
        if (match) {
          const parsed = Number.parseFloat(match[1])
          if (!Number.isNaN(parsed)) {
            q = parsed
          }
        }
      }
      return {
        locale: normalizeLocaleTag(rawTag),
        q,
        index,
      }
    })
    .filter((item): item is { locale: SupportedLocale; q: number; index: number } => item.locale !== null && item.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index))

  return candidates[0]?.locale ?? "en"
}

export { resolveLocale }
