import { Suspense } from "react";
import { OfflineView } from "@/components/offline-view";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <OfflineView />
    </Suspense>
  );
}
