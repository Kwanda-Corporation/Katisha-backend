const mongoose = require('mongoose');
mongoose.connect('mongodb://localhost:27017/vuduka_dev').then(async () => {
  const db = mongoose.connection.db;
  const r = await db.collection('users').updateOne(
    { phone: '+250788888888' },
    { $set: { role: 'system_admin' } }
  );
  console.log('Modified:', r.modifiedCount);
  const user = await db.collection('users').findOne(
    { phone: '+250788888888' },
    { projection: { role: 1, phone: 1 } }
  );
  console.log('User:', JSON.stringify(user));
  await mongoose.disconnect();
}).catch(e => console.error(e));
