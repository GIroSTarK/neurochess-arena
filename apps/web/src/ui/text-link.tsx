import type { ComponentProps } from "react";
import { Link } from "react-router";

import { cx } from "./cx";

export function PrimaryLink({ className, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link
      className={cx(
        "inline-flex min-h-target items-center justify-center rounded-control border border-accent bg-accent px-4 py-2 text-center text-label font-semibold text-on-accent hover:shadow-[inset_0_0_0_2px_var(--color-on-accent)] focus-visible:outline-focus",
        className,
      )}
      {...props}
    />
  );
}

export function TextLink({
  inline = false,
  className,
  ...props
}: ComponentProps<typeof Link> & { readonly inline?: boolean }) {
  return (
    <Link
      className={cx(
        "text-accent underline",
        !inline && "inline-flex min-h-target items-center",
        className,
      )}
      {...props}
    />
  );
}
