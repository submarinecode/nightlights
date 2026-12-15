import Link from "next/link";

export default function NotFound() {
  return (
    <main className="miss">
      <div>
        <p className="kicker">NightEye</p>
        <h1>No such country</h1>
        <p>
          <Link href="/">Return to the globe</Link>
        </p>
      </div>
    </main>
  );
}
