"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowLeft, ShieldCheck, LogOut, LoaderCircle } from "lucide-react"
import { startAuthentication } from "@simplewebauthn/browser"
import { LoginForm } from "@/components/login/login-form"
import { login, logout } from "@/request/login"
import { getPasskeyLoginOptions, verifyPasskeyLogin } from "@/request/webauthn"
import { userInfo as fetchUserInfo } from "@/request/user"
import { type LoginBo } from "@/server/entity/bo/login"
import { type UserInfoVo } from "@/server/entity/vo/user"
import { UserTypeEnum } from "@/server/enums/user-enum"
import { useApp } from "@/app/provider"
import { ThemeSwitcher } from "@/components/layout/theme-switcher"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar"

import { toast } from "sonner"

export default function LoginPage() {
  const { userInfo, setUserInfo, title } = useApp()
  const [currentUser, setCurrentUser] = useState<UserInfoVo | null>(userInfo || null)
  const [checkingSession, setCheckingSession] = useState(!userInfo)
  const [showLoginForm, setShowLoginForm] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [loading, setLoading] = useState(false)
  const [passkeyLoading, setPasskeyLoading] = useState(false)
  const [require2Fa, setRequire2Fa] = useState(false)
  const [tempToken, setTempToken] = useState("")
  const router = useRouter()

  // Detect existing active session
  useEffect(() => {
    if (userInfo) {
      setCurrentUser(userInfo)
      setCheckingSession(false)
      return
    }

    fetchUserInfo()
      .then((info) => {
        if (info) {
          setCurrentUser(info)
          setUserInfo(info)
        }
      })
      .catch(() => {
        // Unauthenticated guest
      })
      .finally(() => {
        setCheckingSession(false)
      })
  }, [userInfo, setUserInfo])

  function handleLogin(params: LoginBo) {
    setLoading(true)

    login(params)
      .then((res) => {
        if (res?.require2Fa && res?.tempToken) {
          setRequire2Fa(true)
          setTempToken(res.tempToken)
          toast.info("Enter your 6-digit Google Authenticator code")
          return
        }

        if (res?.user) {
          setUserInfo(res.user)
          router.replace('/admin')
          return
        }
        return fetchUserInfo().then((info) => {
          if (info) {
            setUserInfo(info)
            router.replace('/admin')
          }
        })
      })
      .catch((err) => {
        console.error('Login failed:', err)
        toast.error(err?.message || "Login failed. Please check your credentials or 2FA code.")
      })
      .finally(() => {
        setLoading(false)
      })
  }

  async function handlePasskeyLogin(username?: string, turnstileToken?: string) {
    setPasskeyLoading(true)
    try {
      const challengeData = await getPasskeyLoginOptions(username)
      const assertion = await startAuthentication({ optionsJSON: challengeData.options as any })
      const res = await verifyPasskeyLogin({
        challengeToken: challengeData.challengeToken,
        response: assertion,
        turnstileToken,
      })

      if (res?.user) {
        setUserInfo(res.user)
        router.replace(res.user.type === UserTypeEnum.ADMIN ? "/admin" : "/photos")
        return
      }

      const info = await fetchUserInfo()
      if (info) {
        setUserInfo(info)
        router.replace(info.type === UserTypeEnum.ADMIN ? "/admin" : "/photos")
      }
    } catch (err: any) {
      if (err?.name === "NotAllowedError") {
        toast.info("Passkey sign-in was cancelled.")
      } else {
        toast.error(err?.message || "Passkey authentication failed.")
      }
    } finally {
      setPasskeyLoading(false)
    }
  }

  function handleLogout() {
    setLoggingOut(true)
    logout()
      .then(() => {
        setUserInfo(null)
        setCurrentUser(null)
        setShowLoginForm(true)
        toast.success("Successfully signed out. You can now log in with another account.")
      })
      .catch((err) => {
        console.error("Logout failed:", err)
        toast.error("Failed to sign out. Please try again.")
      })
      .finally(() => {
        setLoggingOut(false)
      })
  }

  return (
    <div className="relative isolate flex min-h-dvh w-full flex-col items-center justify-center gap-6 overflow-x-clip bg-background p-4 sm:p-6 md:p-10">

      {/* Top action bar: Back to Gallery & Theme Switcher */}
      <div className="relative z-10 w-full max-w-sm flex items-center justify-between gap-2">
        <Link
          href="/photos"
          className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-8 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          <span>Back to Gallery</span>
        </Link>
        <div className="min-w-32">
          <ThemeSwitcher />
        </div>
      </div>

      <main id="main-content" tabIndex={-1} className="relative z-10 flex w-full max-w-sm flex-col gap-6 focus:outline-none">
        {checkingSession ? (
          <div className="flex h-64 items-center justify-center">
            <LoaderCircle className="size-7 animate-spin text-primary" />
          </div>
        ) : currentUser && !showLoginForm ? (
          /* Active session detected: Offer direct entrance to Admin or Sign Out / Switch */
          <Card className="border-border/80 bg-card shadow-sm">
            <CardHeader className="text-center pb-4">
              <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl bg-muted border border-border/60 text-foreground">
                <ShieldCheck className="size-6 stroke-[1.5]" />
              </div>
              <CardTitle className="text-xl font-medium">
                Already Signed In
              </CardTitle>
              <CardDescription className="text-xs leading-relaxed text-muted-foreground">
                You have an active session in <span className="font-semibold text-foreground">{title}</span>
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              {/* User Identity Pill */}
              <div className="flex items-center gap-3 p-3 rounded-xl bg-muted/60 border border-border/50">
                <Avatar size="default">
                  {currentUser.avatar ? (
                    <AvatarImage src={currentUser.avatar} alt={currentUser.username} />
                  ) : null}
                  <AvatarFallback className="font-bold text-xs bg-primary/15 text-primary">
                    {currentUser.username.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="flex flex-col min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold truncate text-foreground">
                      {currentUser.username}
                    </span>
                    <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-muted border border-border/60 text-foreground">
                      {currentUser.type === UserTypeEnum.ADMIN ? "Admin" : "Member"}
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground truncate">
                    Authenticated session active
                  </span>
                </div>
              </div>

              {/* Primary Action Button: Enter Portal */}
              <Button
                className="w-full min-h-11 sm:min-h-9 h-auto gap-2 font-medium cursor-pointer shadow-sm"
                onClick={() => router.push(currentUser.type === UserTypeEnum.ADMIN ? '/admin' : '/photos')}
              >
                <span>
                  {currentUser.type === UserTypeEnum.ADMIN ? 'Enter Admin Portal' : 'Enter Photo Gallery'}
                </span>
              </Button>

              {/* Secondary Action: Sign Out / Switch Account */}
              <Button
                variant="outline"
                className="w-full min-h-11 sm:min-h-9 h-auto gap-2 text-destructive hover:text-destructive hover:bg-destructive/10 border-destructive/20 cursor-pointer"
                disabled={loggingOut}
                onClick={handleLogout}
              >
                {loggingOut ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <LogOut className="size-4" aria-hidden="true" />
                )}
                <span>Sign Out / Switch Account</span>
              </Button>

              {/* Option to show form directly */}
              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => setShowLoginForm(true)}
                  className="min-h-10 sm:min-h-8 px-2 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer hover:underline"
                >
                  Sign in with different credentials
                </button>
              </div>
            </CardContent>
          </Card>
        ) : (
          /* Login Form (with back button if user has active session) */
          <>
            {currentUser && (
              <button
                type="button"
                onClick={() => setShowLoginForm(false)}
                className="inline-flex items-center gap-1.5 min-h-10 sm:min-h-8 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer self-start"
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                <span>Back to active session ({currentUser.username})</span>
              </button>
            )}
            <LoginForm
              loading={loading}
              passkeyLoading={passkeyLoading}
              onLogin={handleLogin}
              onPasskeyLogin={handlePasskeyLogin}
              require2Fa={require2Fa}
              tempToken={tempToken}
              onBackToLogin={() => {
                setRequire2Fa(false)
                setTempToken("")
              }}
            />
          </>
        )}
      </main>
    </div>
  )
}
