import { useEffect, useState } from "react";
import { api } from "../../shared/api";

interface Teacher {
  uid: string;
  name: string;
}

export function TeacherList() {
  const [teachers, setTeachers] = useState<Teacher[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api("/api/admin/teachers")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setTeachers(await response.json());
      })
      .catch(() => setError("Ro'yxatni yuklab bo'lmadi"));
  }, []);

  if (error) return <p>{error}</p>;
  if (!teachers) return <p>Yuklanmoqda...</p>;

  return (
    <div>
      <h2>O'qituvchilar ({teachers.length})</h2>
      <ul>
        {teachers.map((teacher) => (
          <li key={teacher.uid}>{teacher.name}</li>
        ))}
      </ul>
    </div>
  );
}
