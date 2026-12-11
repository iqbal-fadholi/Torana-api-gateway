import { redirect } from "next/navigation";
import SetupForm from "@/components/SetupForm";
import { getServerAuthState } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "First-Run Setup — Custom API Gateway Control Plane",
};

export default async function SetupPage() {
  const auth = await getServerAuthState();
  if (auth.kind === "authenticated") {
    redirect(auth.mustChangePassword ? "/change-password" : "/");
  }
  if (auth.kind === "unauthenticated") {
    redirect("/login");
  }

  return <SetupForm />;
}
