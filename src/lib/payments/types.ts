import type { PaymentStatus } from "@prisma/client";
import type { AsaasProviderErrorDetail } from "./asaas-error-details";
import type { AsaasResponseMeta } from "./asaas-response-meta";

export type PaymentCustomer={internalId:string;name:string;email:string;cpfCnpj?:string;mobilePhone?:string;externalCustomerId?:string};
export type PixPaymentInput={orderId:string;amountCents:number;expiresAt:Date;customer:PaymentCustomer};
export type PixPaymentResult={externalPaymentId:string;externalCustomerId?:string;status:PaymentStatus;pixCode:string;qrCode?:string;expiresAt:Date};
export type PixPaymentDetails={externalPaymentId:string;pixCode:string;qrCode?:string;expiresAt:Date};
export type PaymentStatusResult={externalPaymentId:string;status:PaymentStatus};
export type ParsedPaymentWebhook={provider:string;providerEventId:string;orderId?:string;externalPaymentId?:string;status:PaymentStatus;payload:Record<string,unknown>};
export type PaymentCancelResult="CANCELLED"|"ALREADY_GONE"|"REJECTED"|"UNCERTAIN";
export interface PaymentProvider{readonly code:string;cancelPayment?(externalPaymentId:string):Promise<PaymentCancelResult>;createPixPayment(input:PixPaymentInput):Promise<PixPaymentResult>;getPixPaymentDetails?(externalPaymentId:string):Promise<PixPaymentDetails>;getPaymentStatus(externalPaymentId:string):Promise<PaymentStatusResult>;validateWebhook(payload:unknown):boolean;parseWebhook(payload:unknown):ParsedPaymentWebhook;}
export class PaymentProviderNotConnectedError extends Error{constructor(code:string){super(`Payment provider ${code} não conectado.`);this.name="PaymentProviderNotConnectedError";}}
export class PixPaymentReconciliationRequiredError extends Error{
  // stage e providerErrors: só para o log da falha (sanitizados na origem).
  constructor(public readonly externalPaymentId:string,public readonly externalCustomerId:string|undefined,public readonly providerCode:string,public readonly stage:string|null=null,public readonly providerErrors:AsaasProviderErrorDetail[]=[],public readonly providerResponse:AsaasResponseMeta|null=null){super("PIX_PAYMENT_RECONCILIATION_REQUIRED");this.name="PixPaymentReconciliationRequiredError";}
}
