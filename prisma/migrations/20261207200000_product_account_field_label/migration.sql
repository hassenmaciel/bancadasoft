-- Rótulo do campo de conta no checkout de produto MANUAL/ON_REQUEST sem
-- produto do fornecedor. Coluna opcional e sem default: as linhas existentes
-- ficam NULL e nenhum checkout muda até o campo ser preenchido no Admin.
--
-- Reversão (manual, só depois de reverter o código que usa a coluna):
--   ALTER TABLE "Product" DROP COLUMN IF EXISTS "accountFieldLabel";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261207200000_product_account_field_label';

-- AlterTable
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "accountFieldLabel" TEXT;
