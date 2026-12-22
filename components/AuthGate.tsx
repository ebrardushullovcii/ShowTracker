import type { PropsWithChildren } from "react";
import { useEffect } from "react";
import { useGlobalSearchParams, usePathname, useRouter } from "expo-router";
import { useConvexAuth, useQuery } from "convex/react";
import { Platform, View } from "react-native";
import { api } from "@/convex/_generated/api";
import { useSignOut } from "@/components/SignOutProvider";
import { clearRecent } from "@/lib/recommendation-rotation";
import { clearTrailerMemory } from "@/lib/trailers/device-memory";
import { parsePersonId } from "@/lib/people";
import { AccountApprovalScreen } from "./AccountApprovalScreen";
import { BrandLoader } from "./BrandLoader";

export function AuthGate({ children }: PropsWithChildren) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { isSigningOut } = useSignOut();
  const pathname = usePathname();
  const router = useRouter();
  const { person } = useGlobalSearchParams<{ person?: string }>();
  const access = useQuery(api.access.current, isAuthenticated && !isSigningOut ? {} : "skip");
  const isAuthRoute = pathname === "/login" || pathname === "/register";
  const isLandingRoute = pathname === "/" || pathname === "/lp" || pathname === "/lp/landing";
  const isShareRoute = pathname.startsWith("/share/");
  const isPublicRoute = isAuthRoute || isShareRoute || pathname === "/admin" || (Platform.OS === "web" && isLandingRoute);

  useEffect(() => {
    if (isSigningOut || (!isLoading && !isAuthenticated)) {
      if (Platform.OS === "web") clearRecent();
      void clearTrailerMemory();
    }
    if (isLoading || isSigningOut) {
      return;
    }

    const isNative = Platform.OS !== "web";

    const unauthenticatedRedirect = isNative ? "/login" : "/";

    if (!isAuthenticated && !isPublicRoute) {
      const target = pathname.startsWith("/person/") ? pathname.slice("/person/".length) : "";
      if (parsePersonId(target)) router.replace({ pathname: "/login", params: { person: target } });
      else router.replace(unauthenticatedRedirect);
      return;
    }

    if (isNative && isAuthenticated && isLandingRoute) {
      router.replace("/home");
      return;
    }

    if (isAuthenticated && isAuthRoute) {
      if (person && parsePersonId(person)) router.replace({ pathname: "/person/[id]", params: { id: person } });
      else router.replace("/home");
    }
  }, [isAuthenticated, isLoading, isAuthRoute, isLandingRoute, isPublicRoute, isSigningOut, router, pathname, person]);

  if (isSigningOut || isLoading || (!isAuthenticated && !isPublicRoute) || (isAuthenticated && access === undefined && !isShareRoute)) {
    // The native splash ends once the navigator mounts. The first access
    // check can still be in flight, especially on a cold network connection.
    if (Platform.OS === "ios" && !isSigningOut) {
      return (
        <View className="flex-1 items-center justify-center bg-zinc-950">
          <BrandLoader />
        </View>
      );
    }
    return <></>;
  }

  // Do not mount the app's data hooks until access has been checked.
  if (isAuthenticated && !isShareRoute && (!access || access.status === "pending")) {
    return <AccountApprovalScreen email={access?.email} unavailable={!access} guest={access?.isGuest} />;
  }

  return <>{children}</>;
}
