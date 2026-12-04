import { useEffect, useState } from "react";
import { api } from "../api";
import { ErrorBox } from "../components/ui";

export default function ProfilePage() {
  const [background, setBackground] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.profile().then((p) => setBackground(p.background)).catch((e) => setError(e.message));
  }, []);

  return (
    <div className="page narrow">
      <h1>Your background</h1>
      <p className="muted">
        New knowledge attaches to old knowledge. Describe what you know well, so that lessons use analogies from your
        world. Example: “Backend software engineer, 10 years. Strong in distributed systems and SQL. Weak in
        statistics. University maths, mostly forgotten.”
      </p>
      <textarea rows={6} value={background} onChange={(e) => (setBackground(e.target.value), setSaved(false))} />
      <div className="row">
        <button
          className="primary"
          onClick={() =>
            api
              .saveProfile(background)
              .then(() => setSaved(true))
              .catch((e) => setError(e.message))
          }
        >
          Save
        </button>
        {saved && <span className="muted">Saved.</span>}
      </div>
      <ErrorBox error={error} />
    </div>
  );
}
