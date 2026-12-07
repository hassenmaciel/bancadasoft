"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import CredentialDelivery from "@/components/credential-delivery";
import type { DeliveryDTO } from "@/lib/dto";
import type { CustomerFieldEcho } from "@/lib/customer-field-echo";
import { shouldContinueGuestDeliveryPolling } from "@/lib/order-polling";
import { MANUAL_PENDING_GUEST_MESSAGE } from "@/lib/manual-account-field";

type State = {
  number: string;
  status: string;
  products: string[];
  paymentStatus: string | null;
  delivery: DeliveryDTO | null;
  // Só presente (true) para a licença UnlockTool; calculado no servidor.
  licenseActivation?: boolean;
  // Echo do que o cliente informou no checkout (serial, ECID, conta...).
  customerFields?: CustomerFieldEcho[];
  // Pedido pago na fila de entrega manual (produto manual sem fornecedor).
  manualPending?: boolean;
};
const message = (state: State) =>
  state.delivery
    ? "Seu acesso foi liberado."
    : state.manualPending
      ? MANUAL_PENDING_GUEST_MESSAGE
    : state.paymentStatus === "PAID"
      ? "Pagamento confirmado. Estamos liberando seu acesso."
      : "Aguardando pagamento";

export default function GuestDelivery({ orderId }: { orderId: string }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let token = localStorage.getItem(`bancadasoft:delivery:${orderId}`);
      if (!token && window.location.hash.startsWith("#token=")) {
        token = decodeURIComponent(window.location.hash.slice(7));
        localStorage.setItem(`bancadasoft:delivery:${orderId}`, token);
        history.replaceState(null, "", window.location.pathname);
      }
      if (!token) {
        setError(
          "O acesso seguro deste pedido não está disponível neste navegador.",
        );
        return;
      }
      const response = await fetch(`/api/orders/${orderId}/delivery`, {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = await response.json();
      if (!response.ok) {
        setError(payload.error ?? "Não foi possível consultar o pedido.");
        return;
      }
      if (stopped) return;
      setState(payload.data);
      // FAILED + Payment PAID não é terminal: o backend ainda pode convergir
      // sozinho (ver src/lib/order-polling.ts, mesma regra do checkout
      // principal) — incidente real de 17/09/2026 mostrou que parar aqui era
      // o único motivo de pedidos pagos ficarem presos sem código.
      if (
        shouldContinueGuestDeliveryPolling(
          payload.data.status,
          payload.data.paymentStatus,
          !!payload.data.delivery,
        )
      )
        timer = setTimeout(load, 3000);
    };
    load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [orderId]);
  return (
    <main className="guest-delivery-page">
      <section className="guest-delivery-card">
        <span>BANCADASOFT</span>
        <h1>{state ? message(state) : "Acompanhar pedido"}</h1>
        {state && (
          <>
            <p>Pedido {state.number}</p>
            <p>{state.products.join(", ")}</p>
            {state.delivery && (
              <CredentialDelivery
                {...state.delivery}
                licenseActivation={state.licenseActivation === true}
                customerFields={state.customerFields}
              />
            )}
          </>
        )}
        {error && (
          <p className="guest-delivery-error" role="alert">
            {error}
          </p>
        )}
        <Link href="/">Voltar à loja</Link>
      </section>
    </main>
  );
}
