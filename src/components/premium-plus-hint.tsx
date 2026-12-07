import Link from "next/link";
import {
  PREMIUM_PLUS_HINT_HREF,
  PREMIUM_PLUS_HINT_LABEL,
  PREMIUM_PLUS_HINT_LINK_TEXT,
  premiumPlusHintText,
} from "@/lib/commercial-pricing";

// Linha "Preço Premium Plus: R$ X,XX" + "Recarregar saldo" (só exibição).
// O valor em negrito sai do próprio premiumPlusHintText: o texto continua
// exatamente o mesmo; rótulo e valor ficam juntos ao quebrar a linha.
export default function PremiumPlusHint({ cents, className }: { cents: number; className: string }) {
  const value = premiumPlusHintText(cents).slice(PREMIUM_PLUS_HINT_LABEL.length + 1);
  return (
    <p className={className}>
      <span>
        {PREMIUM_PLUS_HINT_LABEL} <strong>{value}</strong>
      </span>{" "}
      <Link href={PREMIUM_PLUS_HINT_HREF}>{PREMIUM_PLUS_HINT_LINK_TEXT}</Link>
    </p>
  );
}
