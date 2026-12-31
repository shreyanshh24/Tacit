import { gateway } from "./gateway";

export function AddressPanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Address";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}

export function ItemsPanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Items";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}

export function CouponPanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Coupon";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}

export function SlotPanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Time slot";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}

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

export function SummaryPanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Summary";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}

export function HelpPanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Help";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}

export function ReceiptPanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Receipt";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}

export function DonePanel(props: { open: boolean; label?: string }) {
  if (!props.open) return null;
  const heading = props.label ?? "Done";
  return (
    <section className="rounded border p-4">
      <h2 className="text-sm font-semibold">{heading}</h2>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs">Details</span>
      </div>
    </section>
  );
}
