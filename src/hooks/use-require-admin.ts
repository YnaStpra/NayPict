"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { useApp } from "@/app/provider"
import { userInfo as fetchUserInfo } from "@/request/user"
import { UserTypeEnum } from "@/server/enums/user-enum"

interface UseRequireAdminOptions {
  redirectTo?: string | null
}

/**
 * Resolves the current session from context or server and optionally redirects
 * non-admin visitors away from admin-only pages.
 */
export function useRequireAdmin(options: UseRequireAdminOptions = {}) {
  const { redirectTo = "/login" } = options
  const router = useRouter()
  const { userInfo, setUserInfo } = useApp()
  const [fetchDone, setFetchDone] = useState(false)
  const isAdmin = userInfo?.type === UserTypeEnum.ADMIN
  const checkingAuth = !userInfo && !fetchDone

  useEffect(() => {
    let active = true

    if (!userInfo) {
      fetchUserInfo()
        .then((info) => {
          if (!active) return
          if (info) {
            setUserInfo(info)
          }
          if ((!info || info.type !== UserTypeEnum.ADMIN) && redirectTo) {
            router.replace(redirectTo)
          }
        })
        .catch(() => {
          if (active && redirectTo) {
            router.replace(redirectTo)
          }
        })
        .finally(() => {
          if (active) setFetchDone(true)
        })
    } else if (userInfo.type !== UserTypeEnum.ADMIN && redirectTo) {
      router.replace(redirectTo)
    }

    return () => {
      active = false
    }
  }, [userInfo, setUserInfo, router, redirectTo])

  return { userInfo, isAdmin, checkingAuth }
}
