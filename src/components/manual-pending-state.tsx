import { manualPendingEstimateText } from "@/lib/manual-account-field";

// Estado "Pedido recebido" do checkout: pedido pago na fila de entrega manual
// (produto MANUAL/ON_REQUEST sem fornecedor). Nunca promete e-mail.
export default function ManualPendingState({
  account,
  deliveryEstimate,
}: {
  account?: string | null;
  deliveryEstimate?: string | null;
}) {
  return (
    <>
      <span className="state-icon state-success">✓</span>
      <span className="checkout-kicker">Pagamento confirmado</span>
      <h2 id="checkout-title">Pedido recebido</h2>
      <p>
        Seu pedido será entregue manualmente pela nossa equipe
        {account ? (
          <>
            {" "}na conta <b>{account}</b>
          </>
        ) : null}
        .
      </p>
      <p>{manualPendingEstimateText(deliveryEstimate)}</p>
      <p className="checkout-guidance">
        Não é necessário pagar novamente nem manter esta página aberta. Acompanhe em Meus pedidos.
      </p>
    </>
  );
}
