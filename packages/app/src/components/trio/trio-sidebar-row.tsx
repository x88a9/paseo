import { useCallback, type ReactElement } from "react";
import { router, usePathname } from "expo-router";
import Users from "lucide-react-native/icons/users";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { buildTrioRoute, isTrioPathname } from "@/trio/trio-routes";

export const TrioIcon = Users;

/** The Trio entry in the wide sidebar's nav group. The caller shows it only for Trio hosts. */
export function TrioSidebarRow({
  onBeforeNavigate,
}: {
  onBeforeNavigate?: () => void;
}): ReactElement {
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildTrioRoute());
  }, [onBeforeNavigate]);
  return (
    <SidebarHeaderRow
      icon={TrioIcon}
      label="Trio"
      onPress={handlePress}
      isActive={isTrioPathname(pathname)}
      testID="sidebar-trio"
      variant="compact"
    />
  );
}
