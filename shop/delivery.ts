/** Delivery charge in rupees for an order subtotal in rupees. */
export function deliveryFee(subtotal: number) {
  return subtotal >= 500 ? 0 : 49;
}
