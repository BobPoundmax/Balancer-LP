-- CreateTable
CREATE TABLE IF NOT EXISTS "WalletSession" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "biconomySessionData" JSONB,
    "biconomySignersData" JSONB,
    "authMessage" TEXT,
    "authSignature" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WalletSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "WalletSession_walletId_chainId_key" ON "WalletSession"("walletId", "chainId");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'WalletSession_walletId_fkey'
  ) THEN
    ALTER TABLE "WalletSession" ADD CONSTRAINT "WalletSession_walletId_fkey"
      FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
