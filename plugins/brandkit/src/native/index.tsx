import { useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBridge, type NativeHost } from "./bridge";
import Workspace from "./Workspace";

/** Zoer's app already provides the dialog host `useDialogs` needs. Default export Zoer mounts for the `brandkit` workspace (manifest workspace.native). */
export default function BrandkitWorkspace({ host }: { host: NativeHost }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: false } } }));
  const bridge = useMemo(() => createBridge(host), [host]);
  return <QueryClientProvider client={client}>
    <div className="zoer-native-brandkit flex h-full min-h-0 min-w-0 flex-col" data-native-workspace="brandkit">
      <Workspace bridge={bridge} />
    </div>
  </QueryClientProvider>;
}
