"use client"

import type * as React from "react"
import { useTranslations } from "next-intl"

import { Button } from "@/components/ui/button"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"
import {
  Dialog as DialogRoot,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"

type CommonDialogProps = React.ComponentProps<typeof DialogRoot> & {
  className?: string
  title?: React.ReactNode
  description?: React.ReactNode
  trigger?: React.ReactNode
  triggerText?: string
  confirmText?: string
  cancelText?: string
  footer?: React.ReactNode
  showFooter?: boolean
  showCloseButton?: boolean
  contentClassName?: string
  // Whether to prevent autofocus when the mobile terminal is opened, Not blocked by default.
  preventMobileAutoFocus?: boolean
  loading?: boolean
  formId?: string
  onConfirm?: () => void
}

// Dialog Encapsulate common pop-up window structure, Support title, describe, Trigger buttons and custom content areas.
function Dialog({
  className,
  title,
  description,
  trigger,
  triggerText,
  confirmText,
  cancelText,
  footer,
  showFooter = true,
  showCloseButton,
  contentClassName,
  preventMobileAutoFocus = false,
  loading = false,
  formId,
  children,
  onConfirm,
  ...props
}: CommonDialogProps) {
  const t = useTranslations("common")
  const isMobile = useIsMobile() // isMobile Mark whether the current viewport is the mobile terminal.

  return (
    <DialogRoot {...props}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      {!trigger && triggerText && (
        <DialogTrigger asChild>
          <Button type="button">{triggerText}</Button>
        </DialogTrigger>
      )}

      <DialogContent
        className={cn(className, contentClassName)}
        showCloseButton={showCloseButton}
        onOpenAutoFocus={(event) => {
          if (preventMobileAutoFocus && isMobile) {
            event.preventDefault()
          }
        }}
      >
        {(title || description) && (
          <DialogHeader>
            {title && <DialogTitle>{title}</DialogTitle>}
            {description && (
              <DialogDescription>{description}</DialogDescription>
            )}
          </DialogHeader>
        )}

        {children}

        {showFooter && (
          <DialogFooter className="gap-2">
            {footer ?? (
              <>
                <DialogClose asChild>
                  <Button type="button" variant="outline" disabled={loading}>
                    {cancelText ?? t("cancel")}
                  </Button>
                </DialogClose>
                <Button
                  type={formId ? "submit" : "button"}
                  form={formId}
                  disabled={loading}
                  onClick={formId ? undefined : onConfirm}
                >
                  {confirmText ?? t("confirm")}
                </Button>
              </>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </DialogRoot>
  )
}

export { Dialog }
