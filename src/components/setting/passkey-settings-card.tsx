"use client"

import { useEffect, useState } from "react"
import { Fingerprint, Plus, Trash2, LoaderCircle, KeyRound, ShieldCheck } from "lucide-react"
import { startAuthentication, startRegistration } from "@simplewebauthn/browser"
import { toast } from "sonner"
import { userSudoPasskeyOptions, userSudoPasskeyVerify } from "@/request/user"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { SettingItem } from "@/components/setting/setting-item"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  deletePasskey,
  getPasskeyRegisterOptions,
  listPasskeys,
  verifyPasskeyRegistration,
  type WebauthnCredentialVo,
} from "@/request/webauthn"
import { useModalBackHandler } from "@/hooks/use-modal-back-handler"
import { humanizeError } from "@/lib/error-formatter"

export function PasskeySettingsCard() {
  const [passkeys, setPasskeys] = useState<WebauthnCredentialVo[]>([])
  const [loading, setLoading] = useState(true)
  const [addDialogOpen, setAddDialogOpen] = useState(false)
  const [deviceName, setDeviceName] = useState("")
  const [registering, setRegistering] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [elevatingSudo, setElevatingSudo] = useState(false)
  const [supported, setSupported] = useState(false)

  useModalBackHandler(addDialogOpen, setAddDialogOpen)

  useEffect(() => {
    setSupported(typeof window !== "undefined" && "PublicKeyCredential" in window)
    fetchPasskeys()
  }, [])

  function fetchPasskeys() {
    setLoading(true)
    listPasskeys()
      .then((res) => {
        if (Array.isArray(res)) {
          setPasskeys(res)
        }
      })
      .catch((err) => {
        console.warn("Failed to fetch registered passkeys:", err)
      })
      .finally(() => {
        setLoading(false)
      })
  }

  async function handleRegisterPasskey() {
    if (!supported) {
      toast.error("Passkeys are not supported in this browser.")
      return
    }

    setRegistering(true)
    try {
      const options = await getPasskeyRegisterOptions()
      const attestation = await startRegistration({ optionsJSON: options as any })
      await verifyPasskeyRegistration({
        response: attestation,
        name: deviceName.trim() || "Passkey",
      })
      toast.success("Passkey registered")
      setAddDialogOpen(false)
      setDeviceName("")
      fetchPasskeys()
    } catch (err: any) {
      if (err?.name === "NotAllowedError") {
        toast.info("Passkey registration was cancelled.")
      } else if (!err?.__toastShown) {
        toast.error(humanizeError(err?.message || "Failed to register passkey."))
      }
    } finally {
      setRegistering(false)
    }
  }

  async function handleDeletePasskey(id: string) {
    setDeletingId(id)
    try {
      await deletePasskey(id)
      toast.success("Passkey removed")
      setPasskeys((prev) => prev.filter((item) => item.id !== id))
    } catch (err: any) {
      if (!err?.__toastShown) {
        toast.error(humanizeError(err?.message || "Failed to remove passkey."))
      }
    } finally {
      setDeletingId(null)
    }
  }

  async function handleElevateSudoWithPasskey() {
    if (!supported) return
    setElevatingSudo(true)
    try {
      const options = await userSudoPasskeyOptions()
      const assertion = await startAuthentication({ optionsJSON: options as any })
      await userSudoPasskeyVerify(assertion)
      toast.success("Admin Sudo Mode enabled for 15 minutes")
    } catch (err: any) {
      if (err?.name === "NotAllowedError") {
        toast.info("Passkey verification was cancelled.")
      } else if (!err?.__toastShown) {
        toast.error(humanizeError(err?.message || "Failed to verify passkey for Sudo Mode."))
      }
    } finally {
      setElevatingSudo(false)
    }
  }

  return (
    <>
      <SettingItem
        title="Passkeys (Biometric & Security Key Sign-In)"
        description="Use Touch ID, Face ID, Windows Hello, or a hardware FIDO2 key to sign in without typing your password."
      >
        <div className="flex flex-col items-end gap-3 w-full max-w-md">
          <div className="flex items-center gap-2">
            {loading ? (
              <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
            ) : (
              <span className="text-xs text-muted-foreground">
                {passkeys.length === 0
                  ? "No passkeys registered"
                  : `${passkeys.length} passkey${passkeys.length === 1 ? "" : "s"} active`}
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!supported || registering}
              onClick={() => setAddDialogOpen(true)}
              className="gap-1.5"
            >
              <Plus className="size-3.5" />
              <span>Add Passkey</span>
            </Button>
            {passkeys.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!supported || elevatingSudo}
                onClick={handleElevateSudoWithPasskey}
                className="gap-1.5"
                title="Verify with Passkey to elevate Sudo Mode for high-risk settings"
              >
                {elevatingSudo ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="size-3.5" />
                )}
                <span>Unlock Sudo</span>
              </Button>
            )}
          </div>

          {passkeys.length > 0 && (
            <div className="w-full flex flex-col gap-2">
              {passkeys.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-border/60 bg-background/50 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <KeyRound className="size-3.5 text-muted-foreground shrink-0" />
                    <div className="min-w-0">
                      <div className="font-medium text-foreground truncate">{item.name}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {item.backedUp ? "Synced passkey" : "Device-bound key"}
                        {item.lastUsedAt
                          ? ` • Last used ${new Date(item.lastUsedAt).toLocaleDateString()}`
                          : ` • Added ${new Date(item.createdAt).toLocaleDateString()}`}
                      </div>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-destructive shrink-0"
                    disabled={deletingId === item.id}
                    onClick={() => handleDeletePasskey(item.id)}
                    title="Remove passkey"
                  >
                    {deletingId === item.id ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="size-3.5" />
                    )}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingItem>

      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Fingerprint className="size-4" />
              Register New Passkey
            </DialogTitle>
            <DialogDescription>
              Give this passkey a label so you can recognize the device or security key later.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Input
              type="text"
              placeholder="e.g. MacBook Pro Touch ID"
              maxLength={48}
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              disabled={registering}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setAddDialogOpen(false)}
              disabled={registering}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleRegisterPasskey}
              disabled={registering}
              className="gap-1.5"
            >
              {registering && <LoaderCircle className="size-3.5 animate-spin" />}
              Continue with Device
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
