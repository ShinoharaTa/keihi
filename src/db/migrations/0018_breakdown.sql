-- NULL は未判定。明示的に外した口座（0）はマスタ同期で再判定しない。
ALTER TABLE money_accounts ADD COLUMN breakdown INTEGER CHECK (breakdown IN (0, 1));
