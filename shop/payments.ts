import { gateway } from "./gateway";

export async function pay(orderId: string, amountPaise: number) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await gateway.charge(orderId, amountPaise);
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(done => setTimeout(done, attempt * 200));
    }
  }
}
