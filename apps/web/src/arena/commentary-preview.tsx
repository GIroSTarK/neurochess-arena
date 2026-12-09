import { useTranslation } from "react-i18next";

import { useArenaLayoutMode } from "./layout-mode";

export function CommentaryPreview({
  moveLabel,
  text,
  onOpen,
}: {
  readonly moveLabel: string;
  readonly text: string;
  readonly onOpen: () => void;
}) {
  const { t } = useTranslation();
  const mode = useArenaLayoutMode();
  if (mode === "wide") return null;
  return (
    <section
      aria-label={t("telemetry.moveCommentary")}
      className="col-span-full mt-3 min-w-0 border-y border-divider py-2 @arena-wide/arena:hidden"
    >
      <h2 className="text-label font-semibold wrap-anywhere">{moveLabel}</h2>
      <p className="line-clamp-2 min-h-[2lh] text-body wrap-anywhere whitespace-pre-wrap">{text}</p>
      <button
        type="button"
        className="min-h-target max-w-full text-left text-label wrap-anywhere text-accent underline"
        onClick={onOpen}
      >
        {t("telemetry.openCommentary")}
      </button>
    </section>
  );
}
