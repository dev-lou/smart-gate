-- ============================================================
-- 023: Courses table — the course list the console keeps
-- ============================================================
-- A student carries a department, which is the course code. That list used
-- to be hard-coded in the console and in the enrollment wizard. It now lives
-- in this table, so an admin can add a course, rename one or turn one off
-- without a deploy.
-- Run this in the Supabase SQL Editor.
-- ============================================================

CREATE TABLE IF NOT EXISTS courses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- The code the student row stores in `department`, e.g. CICI.
    code TEXT NOT NULL UNIQUE,
    -- The long name, e.g. BS in Computer Engineering. Optional.
    name TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_courses_code ON courses(code);
CREATE INDEX IF NOT EXISTS idx_courses_is_active ON courses(is_active);

-- Keep updated_at fresh (reuses the function from schema.sql)
DROP TRIGGER IF EXISTS update_courses_updated_at ON courses;
CREATE TRIGGER update_courses_updated_at
    BEFORE UPDATE ON courses
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Row Level Security (mirrors the students table)
ALTER TABLE courses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can manage courses" ON courses;
CREATE POLICY "Authenticated users can manage courses"
    ON courses FOR ALL USING (auth.role() = 'authenticated') WITH CHECK (auth.role() = 'authenticated');

-- The station apps read the list without a sign-in.
DROP POLICY IF EXISTS "Anyone can read courses" ON courses;
CREATE POLICY "Anyone can read courses"
    ON courses FOR SELECT USING (true);

-- The four codes the console shipped with, so nothing breaks on day one.
INSERT INTO courses (code) VALUES
    ('CBMSD'),
    ('CICI'),
    ('COAG'),
    ('Education')
ON CONFLICT (code) DO NOTHING;
