/* eslint-disable react-hooks/set-state-in-effect */
"use client"

import { useEffect, useState, type FormEvent } from "react"
import { KeyRound, LoaderCircle } from "lucide-react"
import { cn } from "@/lib/utils"
import { useApp } from "@/app/provider"
import { NaypictLogo } from "@/components/icons/naypict-logo"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent, CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldGroup,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { type LoginBo } from "@/server/entity/bo/login"
import { useTranslations } from "next-intl"
import { Turnstile } from "@/components/common/turnstile"

interface LoginFormProps extends React.ComponentProps<"div"> {
  loading?: boolean
  passkeyLoading?: boolean
  onLogin: (params: LoginBo) => void
  onPasskeyLogin?: (username?: string, turnstileToken?: string) => void
}

export function LoginForm({
  className,
  loading = false,
  passkeyLoading = false,
  onLogin,
  onPasskeyLogin,
  require2Fa = false,
  tempToken = "",
  onBackToLogin,
  ...props
}: LoginFormProps & {
  require2Fa?: boolean;
  tempToken?: string;
  onBackToLogin?: () => void;
}) {
  const t = useTranslations("login")
  const { title } = useApp()
  const [form, setForm] = useState<LoginBo>({
    username: "",
    password: "",
  })
  const [totpCode, setTotpCode] = useState("")
  const [turnstileToken, setTurnstileToken] = useState("")
  const [passkeySupported, setPasskeySupported] = useState(false)

  useEffect(() => {
    setPasskeySupported(typeof window !== "undefined" && "PublicKeyCredential" in window)
  }, [])

  useEffect(() => {
    const username = process.env.NEXT_PUBLIC_DEMO_USERNAME

    if (!username) return

    setForm((prev) => ({
      ...prev,
      username: username || prev.username,
    }))
  }, [])

  function updateField(field: keyof LoginBo, value: string) {
    setForm((prev) => ({
      ...prev,
      [field]: value,
    }))
  }

  function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (require2Fa && tempToken) {
      onLogin({
        username: form.username.trim(),
        password: form.password,
        tempToken,
        code: totpCode.trim(),
        turnstileToken: turnstileToken || undefined,
      })
      return
    }

    onLogin({
      username: form.username.trim(),
      password: form.password,
      turnstileToken: turnstileToken || undefined,
    })
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card className="shadow-lg shadow-black/10">
        <CardHeader>
          <CardTitle className="text-xl font-semibold flex gap-3 items-center">
            <NaypictLogo className="size-10 text-foreground shrink-0" />
            {title} Admin Portal
          </CardTitle>
          <CardDescription>
            {require2Fa
              ? "Enter the 6-digit verification code from your Google Authenticator app"
              : "Enter your admin credentials to manage your gallery"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submitLogin}>
            {require2Fa ? (
              <FieldGroup>
                <Field>
                  <div className="flex flex-col gap-2">
                    <label className="text-xs font-medium text-muted-foreground">
                      Google Authenticator Verification Code (6 Digits)
                    </label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={6}
                      placeholder="000000"
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                      className="bg-white/50 text-center tracking-[0.5em] text-lg font-mono"
                      autoFocus
                      required
                    />
                  </div>
                </Field>
                <Field className="mt-2 flex flex-col gap-2">
                  <Button type="submit" disabled={loading || totpCode.length !== 6}>
                    {loading && <LoaderCircle className="animate-spin mr-2" />}
                    Verify & Sign In
                  </Button>
                  {onBackToLogin && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={onBackToLogin}
                      disabled={loading}
                    >
                      Back to Login
                    </Button>
                  )}
                </Field>
              </FieldGroup>
            ) : (
              <FieldGroup>
                <Field>
                  <Input
                    type="text"
                    placeholder={t("username")}
                    value={form.username}
                    onChange={(event) => updateField("username", event.target.value)}
                    className="bg-white/50"
                    required
                  />
                </Field>
                <Field>
                  <Input
                    type="password"
                    placeholder={t("password")}
                    value={form.password}
                    onChange={(event) => updateField("password", event.target.value)}
                    className="bg-white/50"
                    required
                  />
                </Field>
                <Turnstile
                  onVerify={(token) => setTurnstileToken(token)}
                  onExpire={() => setTurnstileToken("")}
                  className="flex justify-center my-1"
                />
                <Field className="mb-2 flex flex-col gap-2">
                  <Button type="submit" disabled={loading || passkeyLoading}>
                    {loading && <LoaderCircle className="animate-spin" />}
                    {t("signIn")}
                  </Button>
                  {passkeySupported && onPasskeyLogin && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={loading || passkeyLoading}
                      onClick={() => onPasskeyLogin(form.username.trim() || undefined, turnstileToken || undefined)}
                      className="gap-2"
                    >
                      {passkeyLoading ? (
                        <LoaderCircle className="size-4 animate-spin" />
                      ) : (
                        <KeyRound className="size-4" />
                      )}
                      <span>Sign in with Passkey</span>
                    </Button>
                  )}
                </Field>
              </FieldGroup>
            )}
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
