export interface Item { amountPaise: number; quantity: number }

export function cartTotal(items: Item[]) {
  return items.reduce((sum, item) => sum + item.amountPaise * item.quantity, 0);
}
