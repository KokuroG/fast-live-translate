import { useEffect, useId, useRef, type ReactNode } from "react";

interface TopLayerDialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 封装原生 HTMLDialogElement 顶层弹窗，支持 closedby="any" 轻触外部关闭及回退逻辑。
 */
export function TopLayerDialog({ open, title, onClose, children }: TopLayerDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.removeAttribute("data-closing");
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const handleCancel = (evt: Event) => {
      evt.preventDefault();
      onClose();
    };

    const handleBackdropFallback = (evt: MouseEvent) => {
      if ("closedBy" in HTMLDialogElement.prototype) {
        return;
      }
      if (evt.target !== dialog) {
        return;
      }
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= evt.clientY &&
        evt.clientY <= rect.top + rect.height &&
        rect.left <= evt.clientX &&
        evt.clientX <= rect.left + rect.width;
      if (!inside) {
        onClose();
      }
    };

    const handleClose = () => {
      onClose();
    };

    dialog.addEventListener("cancel", handleCancel);
    dialog.addEventListener("click", handleBackdropFallback);
    dialog.addEventListener("close", handleClose);
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("click", handleBackdropFallback);
      dialog.removeEventListener("close", handleClose);
    };
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      className="flt-dialog"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="dialog-head">
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        <button type="button" className="btn btn-compact" onClick={onClose}>
          关闭
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}
