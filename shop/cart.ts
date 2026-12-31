export interface Item { price: number; quantity: number }

export function cartTotal(items: Item[]) {
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return parseFloat((total * 1.18).toFixed(2));
}
