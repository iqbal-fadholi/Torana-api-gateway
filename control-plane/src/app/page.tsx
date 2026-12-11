import { redirect } from "next/navigation";
import GatewayConsole from "@/components/GatewayConsole";
import { getServerAuthState } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const auth = await getServerAuthState();

  if (auth.kind === "setup_required") {
    redirect("/setup");
  }
  if (auth.kind === "unauthenticated") {
    const query = auth.reason === "disabled" ? "?reason=disabled" : "";
    redirect(`/login${query}`);
  }
  if (auth.mustChangePassword) {
    redirect("/change-password");
  }

  return (
    <GatewayConsole
      initialActor={auth.actor}
      initialUser={auth.user}
      initialPrivileges={auth.privileges}
    />
  );
}
