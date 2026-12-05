"use client"

import { useState, type FormEvent } from "react"

import { toast } from "sonner"
import { Dialog } from "@/components/common/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { userSetUserPassword } from "@/request/user"
import { useTranslations } from "next-intl"

interface UpdatePasswordProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

// Render the current user's password change popup window.
export function UpdatePassword({ open, onOpenChange }: UpdatePasswordProps) {
  const t = useTranslations("layout.password")
  // password Save the currently entered new password.
  const [password, setPassword] = useState("")
  // confirmPassword Save the currently entered confirmation password.
  const [confirmPassword, setConfirmPassword] = useState("")
  // error Save password input box verification error.
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  // Reset change password form.
  function resetForm() {
    setPassword("")
    setConfirmPassword("")
    setError("")
    setLoading(false)
  }

  // Update the password input box content.
  function updatePassword(value: string) {
    setPassword(value)
    setError("")
  }

  // Update the content of the confirmation password input box.
  function updateConfirmPassword(value: string) {
    setConfirmPassword(value)
    setError("")
  }

  // Handle pop-up window opening status changes.
  function handleOpenChange(nextOpen: boolean) {
    onOpenChange(nextOpen)

    if (!nextOpen) {
      resetForm()
    }
  }

  // Submit new password for current user.
  async function submitPassword() {
    if (loading) return
    const nextPassword = password.trim()
    const nextConfirmPassword = confirmPassword.trim()

    if (!nextPassword) {
      setError(t("passwordRequired"))
      return
    }

    if (!nextConfirmPassword) {
      setError(t("confirmationRequired"))
      return
    }

    if (nextPassword !== nextConfirmPassword) {
      setError(t("passwordMismatch"))
      return
    }

    setLoading(true)
    try {
      await userSetUserPassword({ password: nextPassword })
      toast.success(t("success") || "Password updated")
      onOpenChange(false)
      resetForm()
    } catch (err: unknown) {
      console.error("Failed to update password:", err)
      toast.error(err instanceof Error ? err.message : "Failed to update password")
    } finally {
      setLoading(false)
    }
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    void submitPassword()
  }

  return (
    <Dialog
      title={t("title")}
      className="w-full sm:max-w-sm"
      open={open}
      loading={loading}
      formId="update-password-form"
      showCloseButton={false}
      onOpenChange={handleOpenChange}
    >
      <form id="update-password-form" onSubmit={handleSubmit} className="grid gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="update-new-password">{t("newPassword")}</Label>
          <Input
            id="update-new-password"
            name="newPassword"
            autoComplete="new-password"
            value={password}
            placeholder={t("newPassword")}
            type="password"
            disabled={loading}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "update-password-error" : undefined}
            onChange={(event) => updatePassword(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="update-confirm-password">{t("confirmPassword")}</Label>
          <Input
            id="update-confirm-password"
            name="confirmPassword"
            autoComplete="new-password"
            value={confirmPassword}
            placeholder={t("confirmPassword")}
            type="password"
            disabled={loading}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "update-password-error" : undefined}
            onChange={(event) => updateConfirmPassword(event.target.value)}
          />
        </div>
        {error && (
          <p id="update-password-error" role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  )
}
