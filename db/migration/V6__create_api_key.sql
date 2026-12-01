-- API keys that apps (SDKs) send in X-Api-Key to read their company's flags.
-- Only the SHA-256 of the key is stored; the key itself is shown once, when it is created.
-- key_prefix (e.g. "tf_Ab3dE9xQ") is kept so people can tell their keys apart.
CREATE TABLE api_key (
    id         UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID         NOT NULL REFERENCES company (id),
    name       VARCHAR(100) NOT NULL,
    key_prefix VARCHAR(16)  NOT NULL,
    key_hash   CHAR(64)     NOT NULL,
    created_by UUID         NOT NULL REFERENCES app_user (id),
    revoked_at TIMESTAMPTZ,
    revoked_by UUID         REFERENCES app_user (id),
    is_deleted BOOLEAN      NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT ck_api_key_name CHECK (btrim(name) <> ''),
    -- A revoked key always records who revoked it.
    CONSTRAINT ck_api_key_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);

-- Not partial: a revoked or deleted key must still be found by its hash, so it is rejected, never reused.
CREATE UNIQUE INDEX uq_api_key_hash ON api_key (key_hash);

CREATE INDEX ix_api_key_company_id ON api_key (company_id);
