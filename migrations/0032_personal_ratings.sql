CREATE TABLE personal_ratings (
  id INTEGER PRIMARY KEY,
  movie_id TEXT NOT NULL REFERENCES ratings(movie_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  score REAL NOT NULL CHECK (
    score >= 0
    AND score <= 5
    AND score * 2 = CAST(score * 2 AS INTEGER)
  ),
  phrase TEXT CHECK (length(trim(phrase)) BETWEEN 1 AND 120),
  UNIQUE (movie_id, user_id)
);
