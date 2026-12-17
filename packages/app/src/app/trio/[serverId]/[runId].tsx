import { useLocalSearchParams } from "expo-router";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { TrioRunScreen } from "@/screens/trio-run-screen";

export default function TrioRunRoute() {
  const params = useLocalSearchParams<{ serverId?: string; runId?: string }>();
  return (
    <HostRouteBootstrapBoundary>
      <TrioRunScreen serverId={params.serverId ?? ""} runId={params.runId ?? ""} />
    </HostRouteBootstrapBoundary>
  );
}
