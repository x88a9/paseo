import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { TrioScreen } from "@/screens/trio-screen";

export default function TrioRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <TrioScreen />
    </HostRouteBootstrapBoundary>
  );
}
