ALTER TABLE "Inventario" ADD COLUMN "tecnico" TEXT;
ALTER TABLE "Inventario" ADD COLUMN "chamadoProtocolo" TEXT;
ALTER TABLE "Inventario" ADD COLUMN "realizadoEm" TIMESTAMP(3);
ALTER TABLE "Inventario" ADD COLUMN "origem" TEXT NOT NULL DEFAULT 'PLANILHA';
ALTER TABLE "Inventario" ADD COLUMN "atualizadoPor" TEXT;
