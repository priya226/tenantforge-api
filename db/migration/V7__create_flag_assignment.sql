-- Places taken in a flag's COUNT rollouts: one row per end user who got the flag ON from a pool.
-- pool is '*' (the flag's own rollout) or "attribute=value" (a COUNT rule); attribute <= 64 + '=' + value <= 200.
-- A user who got a place keeps it, even if the limit is lowered later; rows are not deleted with the flag.
CREATE TABLE flag_assignment (
    id         UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID         NOT NULL REFERENCES company (id),
    flag_id    UUID         NOT NULL REFERENCES feature_flag (id),
    pool       VARCHAR(265) NOT NULL,
    user_key   VARCHAR(200) NOT NULL,
    is_deleted BOOLEAN      NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT ck_flag_assignment_pool CHECK (pool = '*' OR pool LIKE '_%=_%'),
    CONSTRAINT ck_flag_assignment_user_key CHECK (btrim(user_key) <> '')
);

-- One place per user per pool; also serves "does this user have a place?" and "how many places are taken?".
CREATE UNIQUE INDEX uq_flag_assignment_user ON flag_assignment (flag_id, pool, user_key) WHERE is_deleted = false;

CREATE INDEX ix_flag_assignment_company_id ON flag_assignment (company_id);
