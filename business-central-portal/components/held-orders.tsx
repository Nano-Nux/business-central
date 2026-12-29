"use client";

import { useEffect, useState } from "react";
import { getMetadata, putMetadata, type OfflineScope } from "@/lib/offline-db";

type Held<T> = { id: string; heldAt: string; items: number; label: string; draft: T };

/** Orders set aside on this device while another customer is served. */
export function HeldOrders<T>({
  scope,
  shopId,
  current,
  onHeld,
  onResume,
}: {
  scope: OfflineScope | null;
  shopId: string;
  current: { items: number; label: string; draft: T };
  onHeld: () => void;
  onResume: (draft: T) => void;
}) {
  const [held, setHeld] = useState<Held<T>[]>([]);
  const name = `pos-held:${shopId}`;

  useEffect(() => {
    if (!scope) return;
    let active = true;
    void getMetadata<Held<T>[]>(scope, name)
      .then((saved) => {
        if (active) setHeld(saved ?? []);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [name, scope]);

  if (!scope || (!current.items && !held.length)) return null;

  async function store(next: Held<T>[]) {
    await putMetadata(scope!, name, next);
    setHeld(next);
  }

  return (
    <div className="held-orders">
      {current.items > 0 && (
        <button
          type="button"
          className="button button-secondary"
          onClick={() =>
            void store([
              ...held,
              { ...current, id: `${Date.now()}`, heldAt: new Date().toISOString() },
            ]).then(onHeld)
          }
        >
          Hold order
        </button>
      )}
      {held.map((order) => (
        <button
          key={order.id}
          type="button"
          className="button button-secondary"
          disabled={current.items > 0}
          title={current.items > 0 ? "Hold or finish the current order first" : undefined}
          onClick={() =>
            void store(held.filter((item) => item.id !== order.id)).then(() =>
              onResume(order.draft),
            )
          }
        >
          Resume {order.label || "order"} · {order.items} ·{" "}
          {new Date(order.heldAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </button>
      ))}
    </div>
  );
}
