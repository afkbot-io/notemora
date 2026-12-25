import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "./Icon";
export function ActionMenu({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = menu.current;
    const button = trigger.current;
    if (!opened || !panel || !button) return;
    const position = () => {
      const anchor = button.getBoundingClientRect();
      const below = innerHeight - anchor.bottom - 12;
      const above = anchor.top - 12;
      const up = below < panel.scrollHeight && above > below;
      panel.style.maxHeight = Math.max(80, up ? above : below) + "px";
      panel.style.top =
        (up ? anchor.top - 4 - panel.offsetHeight : anchor.bottom + 4) + "px";
      panel.style.left =
        Math.max(
          8,
          Math.min(
            innerWidth - panel.offsetWidth - 8,
            anchor.right - panel.offsetWidth,
          ),
        ) + "px";
    };
    panel.showPopover();
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    };
  }, [opened]);
  useEffect(() => {
    if (!opened) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target))
        setOpened(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [opened]);
  function close() {
    setOpened(false);
    trigger.current?.focus();
  }
  return (
    <div
      ref={ref}
      className="site-menu"
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !ref.current?.contains(event.relatedTarget)
        )
          setOpened(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && opened) close();
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="site-menu-trigger"
        aria-label={label}
        aria-expanded={opened}
        onClick={() => setOpened((value) => !value)}
      >
        Действия
        <Icon name={opened ? "up" : "down"} />
      </button>
      {opened && (
        <div
          className="site-menu-options"
          ref={menu}
          popover="manual"
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button:enabled")
            )
              close();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
