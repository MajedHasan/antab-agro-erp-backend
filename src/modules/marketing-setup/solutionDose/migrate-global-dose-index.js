const mongoose = require("mongoose");

const mongoUri = process.env.MONGO_URI;
const indexName = "solutionId_1_amount_1_unit_1";

async function migrateGlobalDoseIndex() {
  if (!mongoUri) {
    throw new Error("MONGO_URI must be set before running this migration.");
  }

  await mongoose.connect(mongoUri);

  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("MongoDB connection is not available.");
  }

  const collectionExists = await db
    .listCollections({ name: "solutiondoses" })
    .hasNext();

  if (!collectionExists) {
    await db.createCollection("solutiondoses");
  }

  const collection = db.collection("solutiondoses");
  const indexes = await collection.indexes();
  const existingIndex = indexes.find((index) => index.name === indexName);

  if (existingIndex) {
    await collection.dropIndex(indexName);
  }

  await collection.createIndex(
    { solutionId: 1, amount: 1, unit: 1 },
    {
      name: indexName,
      unique: true,
      partialFilterExpression: {
        solutionId: { $type: "objectId" },
      },
    },
  );
}

migrateGlobalDoseIndex()
  .then(() => {
    console.log("Global dose index migration completed.");
  })
  .catch((error) => {
    console.error("Global dose index migration failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
