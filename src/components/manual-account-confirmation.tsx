import { isValidManualAccountValue, manualAccountConfirmationText } from "@/lib/manual-account-field";

// Conferência obrigatória do campo de conta do produto manual antes do
// pagamento. Mostra o valor exatamente como será enviado (aparado); só aparece
// com um valor válido. Estado controlado pelo checkout; nada é persistido.
export default function ManualAccountConfirmation({
  value,
  label,
  checked,
  onChange,
}: {
  value: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const trimmed = value.trim();
  if (!isValidManualAccountValue(trimmed)) return null;
  return (
    <label htmlFor="checkout-manual-account-confirm" className="license-confirmation">
      <input
        id="checkout-manual-account-confirm"
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        required
      />
      <span>{manualAccountConfirmationText(trimmed, label)}</span>
    </label>
  );
}
