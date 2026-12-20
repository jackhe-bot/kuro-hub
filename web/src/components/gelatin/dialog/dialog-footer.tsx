import { buttonVariants } from "@/components/gelatin/button/button-variants";
import { commonMessages, useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DialogClose } from "@ui-sdk/react/dialog";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type DialogFooterProps = PartProps<"div"> & {
  showCloseButton?: boolean;
};

export function DialogFooter({
  showCloseButton = false,
  className: classNameProp,
  children,
  render,
  ...props
}: DialogFooterProps) {
  const className = resolveClassName(classNameProp, {});
  const messages = useMessages("common", commonMessages);
  const appearance = useAppearance(undefined);
  return renderElement(
    "div",
    {
      "data-slot": "dialog-footer",
      className: modalText({ layout: "dialog" }).footer({ className }),
      ...props,
      children: (
        <>
          {children}
          {showCloseButton ? (
            <DialogClose className={buttonVariants({ appearance, variant: "outline" })}>
              {messages.close}
            </DialogClose>
          ) : null}
        </>
      ),
    },
    render,
  );
}
