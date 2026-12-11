import { redirect } from "next/navigation";
import LoginForm from "@/components/LoginForm";
import { getServerAuthState } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sign In — Custom API Gateway Control Plane",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; next?: string }>;
}) {
  const auth = await getServerAuthState();
  if (auth.kind === "setup_required") {
    redirect("/setup");
  }
  if (auth.kind === "authenticated") {
    redirect(auth.mustChangePassword ? "/change-password" : "/");
  }

  const sp = await searchParams;
  const reason = typeof sp.reason === "string" ? sp.reason : undefined;
  const nextPath = typeof sp.next === "string" ? sp.next : undefined;

  return <LoginForm reason={reason} nextPath={nextPath} />;
}
