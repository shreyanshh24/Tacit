import { gateway } from "./gateway";

export async function pay(orderId: string, amountPaise: number) {
  return gateway.charge(orderId, amountPaise);
}
