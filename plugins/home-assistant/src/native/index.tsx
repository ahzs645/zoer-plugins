import { useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBridge, type NativeHost } from "./bridge";
import Workspace from "./Workspace";

/** Default export Zoer mounts for the `home-assistant` workspace (manifest workspace.native). */
export default function HomeAssistantWorkspace({ host }: { host: NativeHost }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: false } } }));
  const bridge = useMemo(() => createBridge(host), [host]);
  return <QueryClientProvider client={client}>
    <div className="zoer-native-home-assistant flex h-full min-h-0 min-w-0 flex-col" data-native-workspace="home-assistant">
      <Workspace bridge={bridge} />
    </div>
  </QueryClientProvider>;
}
