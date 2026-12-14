-- True while an account still has a password somebody else chose (a new account, or one an admin reset).
ALTER TABLE "users" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
