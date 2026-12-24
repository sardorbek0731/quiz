import { Navigate, Route, Routes } from "react-router";
import { DashboardPage } from "./app/DashboardPage";
import { ProtectedRoute } from "./app/ProtectedRoute";
import { useAuth } from "./features/auth/authContext";
import { LoginPage } from "./features/auth/LoginPage";
import { AdminPage } from "./features/admin/AdminPage";
import { TeacherPage } from "./features/teacher/TeacherPage";
import { RegisterPage } from "./features/auth/RegisterPage";

function App() {
  const { user, loading } = useAuth();

  if (loading) return <p>Yuklanmoqda...</p>;

  return (
    <Routes>
      <Route
        path="/login"
        element={user ? <Navigate to="/" replace /> : <LoginPage />}
      />
      <Route
        path="/register"
        element={user ? <Navigate to="/" replace /> : <RegisterPage />}
      />
      <Route element={<ProtectedRoute role="admin" />}>
        <Route path="/admin" element={<AdminPage />} />
      </Route>
      <Route element={<ProtectedRoute role="teacher" />}>
        <Route path="/teacher" element={<TeacherPage />} />
      </Route>
      <Route element={<ProtectedRoute role="student" />}>
        <Route
          path="/student"
          element={<DashboardPage title="O'quvchi paneli" />}
        />
      </Route>
      <Route path="*" element={<ProtectedRoute />} />
    </Routes>
  );
}

export default App;
