import { lazy, Suspense, useEffect, useState } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import { api, courseApi } from "./api";
import { TermsProvider } from "./components/terms";
import Library from "./pages/Library";
import SourcePage from "./pages/SourcePage";
import ConceptPage from "./pages/ConceptPage";
import ReviewPage from "./pages/ReviewPage";
import ProgressPage from "./pages/ProgressPage";
import ProfilePage from "./pages/ProfilePage";
import ReferencesPage from "./pages/ReferencesPage";
import ReferenceView from "./pages/ReferenceView";
import CoursesPage, { AllCoursesReview } from "./pages/CoursesPage";
import CoursePage from "./pages/CoursePage";
import LecturePage from "./pages/LecturePage";

// The 3D graph pulls in three.js: load it only when the Graph page opens.
const GraphPage = lazy(() => import("./pages/GraphPage"));

export default function App() {
  const [due, setDue] = useState(0);
  const [cardsDue, setCardsDue] = useState(0);
  const location = useLocation();
  useEffect(() => {
    api.review().then((r) => setDue(r.length)).catch(() => {});
    courseApi.dueCount().then((r) => setCardsDue(r.count)).catch(() => {});
  }, [location.pathname]);

  return (
    <TermsProvider>
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand">
          Knowledge Ore
        </NavLink>
        <nav>
          <NavLink to="/" end>
            Library
          </NavLink>
          <NavLink to="/graph">Graph</NavLink>
          <NavLink to="/references">References</NavLink>
          <NavLink to="/progress">Progress</NavLink>
          <NavLink to="/courses">
            Courses{cardsDue > 0 && <span className="count">{cardsDue}</span>}
          </NavLink>
          <NavLink to="/review">
            Review{due > 0 && <span className="count">{due}</span>}
          </NavLink>
          <NavLink to="/profile">Profile</NavLink>
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Library />} />
          <Route path="/source/:id/*" element={<SourcePage />} />
          <Route path="/concept/:key" element={<ConceptPage />} />
          <Route path="/graph" element={<Suspense fallback={null}><GraphPage /></Suspense>} />
          <Route path="/review" element={<ReviewPage />} />
          <Route path="/progress" element={<ProgressPage />} />
          <Route path="/references" element={<ReferencesPage />} />
          <Route path="/references/:id" element={<ReferenceView />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/courses" element={<CoursesPage />} />
          <Route path="/courses/review" element={<AllCoursesReview />} />
          <Route path="/courses/:id" element={<CoursePage />} />
          <Route path="/lecture/:id" element={<LecturePage />} />
        </Routes>
      </main>
    </div>
    </TermsProvider>
  );
}
