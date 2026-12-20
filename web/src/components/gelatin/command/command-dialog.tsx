import { Dialog } from "@/components/gelatin/dialog/dialog";
import { DialogContent } from "@/components/gelatin/dialog/dialog-content";
import { DialogDescription } from "@/components/gelatin/dialog/dialog-description";
import { DialogTitle } from "@/components/gelatin/dialog/dialog-title";
import { useMessages } from "@/components/gelatin/controls/messages";
import type { ComponentProps } from "react";

import { commandMessages } from "./command-messages";

type CommandDialogProps = ComponentProps<typeof Dialog> & {
  title?: string;
  description?: string;
  showCloseButton?: boolean;
  className?: string;
};

export function CommandDialog({
  title,
  description,
  showCloseButton = false,
  className,
  children,
  ...props
}: CommandDialogProps) {
  const messages = useMessages("command", commandMessages);
  return (
    <Dialog {...props}>
      <DialogContent
        showCloseButton={showCloseButton}
        className={[
          "gap-0 overflow-hidden bg-popover p-0 not-data-[presentation=sheet]:mt-[20dvh] not-data-[presentation=sheet]:mb-auto",
          "**:data-[slot=command]:rounded-none **:data-[slot=command]:bg-transparent",
          "**:data-[slot=command-input-wrapper]:h-12 **:data-[slot=command-input-wrapper]:[&_svg]:size-5",
          "data-[presentation=sheet]:flex data-[presentation=sheet]:h-[85dvh] data-[presentation=sheet]:flex-col data-[presentation=sheet]:pb-[env(safe-area-inset-bottom)]",
          "data-[presentation=sheet]:**:data-[slot=command]:h-auto data-[presentation=sheet]:**:data-[slot=command]:min-h-0 data-[presentation=sheet]:**:data-[slot=command]:flex-1",
          "data-[presentation=sheet]:**:data-[slot=command-list]:max-h-none data-[presentation=sheet]:**:data-[slot=command-list]:min-h-0 data-[presentation=sheet]:**:data-[slot=command-list]:flex-1",
          "data-[presentation=sheet]:**:data-[slot=command-footer]:hidden",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <DialogTitle className="sr-only">{title ?? messages.dialogTitle}</DialogTitle>
        <DialogDescription className="sr-only">
          {description ?? messages.dialogDescription}
        </DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}
