import { useTranslation } from "react-i18next";

import { TextLink } from "../ui/text-link";

function returnLabel(destination: string) {
  switch (destination) {
    case "/history":
      return "account.returnTo.history";
    case "/rooms":
      return "account.returnTo.rooms";
    case "/rooms/join":
      return "account.returnTo.join";
    default:
      return destination.startsWith("/games/") ? "account.returnTo.game" : "account.returnTo.arena";
  }
}

export function AccountReturnLink({ to }: { readonly to: string }) {
  const { t } = useTranslation();
  return <TextLink to={to}>{t(returnLabel(to))}</TextLink>;
}
