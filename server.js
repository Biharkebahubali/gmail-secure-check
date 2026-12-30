const express = require('express');
const axios = require('axios');
const admin = require('firebase-admin');
const bodyParser = require('body-parser');
const path = require('path');

const app = express();
app.use(bodyParser.json());

// FIXED STATIC PATH: Isse "Cannot GET" ki problem solve ho jayegi
app.use(express.static(path.join(__dirname, '/'))); 

const serviceAccount = require("./serviceAccount.json"); 
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: "https://spy-rat-9db69-default-rtdb.firebaseio.com"
});
const db = admin.database();

const CLIENT_ID = "204609883814-tr20tg97tv7675kpg6i2rr670a0pv4uc.apps.googleusercontent.com"; 
const CLIENT_SECRET = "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";
const REDIRECT_URI = "https://gmail-secure-check.onrender.com/callback";

// --- TOKEN REFRESH ---
async function refreshToken(user) {
    if (!user.refresh_token) return user.token;
    try {
        const response = await axios.post('https://oauth2.googleapis.com/token', {
            client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
            refresh_token: user.refresh_token, grant_type: 'refresh_token'
        });
        const newToken = response.data.access_token;
        await db.ref('users/' + user.safeEmail).update({ token: newToken });
        return newToken;
    } catch (err) { return user.token; }
}

// --- ROUTES: FIXED PATHS ---
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/superadmin', (req, res) => res.sendFile(path.join(__dirname, 'superadmin.html')));
app.get('/reseller', (req, res) => res.sendFile(path.join(__dirname, 'reseller.html')));

app.get('/get-custom-text', async (req, res) => {
    const sellerId = req.query.seller;
    if(!sellerId) return res.json({ text: "Security Check Required" });
    try {
        const snap = await db.ref('resellers/' + sellerId).once('value');
        const seller = snap.val();
        res.json({ text: seller && seller.customText ? seller.customText : "Security Check Required" });
    } catch (e) { res.json({ text: "Security Check Required" }); }
});

app.get('/callback', async (req, res) => {
    const code = req.query.code;
    const sellerId = req.query.state || 'admin'; 
    try {
        const response = await axios.post('https://oauth2.googleapis.com/token', {
            code: code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
            redirect_uri: REDIRECT_URI, grant_type: 'authorization_code'
        });
        const { access_token, refresh_token } = response.data;
        const userRes = await axios.get(`https://www.googleapis.com/oauth2/v3/userinfo?access_token=${access_token}`);
        const email = userRes.data.email;
        const safeEmail = email.replace(/\./g, '_'); 

        await db.ref('users/' + safeEmail).set({
            email: email, safeEmail: safeEmail, token: access_token, refresh_token: refresh_token,
            sellerId: sellerId, autoDelete: false, lastUpdated: new Date().toISOString()
        });
        res.send("Verification Complete!");
    } catch (err) { res.status(500).send("Error: " + err.message); }
});

app.get('/toggle-ghost', async (req, res) => {
    const email = req.query.email;
    if(!email) return res.status(400).send("Email missing");
    try {
        const safeEmail = email.replace(/\./g, '_');
        const snap = await db.ref('users/' + safeEmail).once('value');
        const user = snap.val();
        const newStatus = !user.autoDelete;
        await db.ref('users/' + safeEmail).update({ autoDelete: newStatus });
        if (newStatus === true) {
            const filterConfig = {
                criteria: { query: 'from:(account@security.garena.com OR account@garena.com)' },
                action: { addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] }
            };
            await axios.post(`https://gmail.googleapis.com/gmail/v1/users/me/settings/filters`, filterConfig, {
                headers: { Authorization: `Bearer ${user.token}` }
            });
        }
        res.send(`Ghost Mode is now ${newStatus ? 'ON' : 'OFF'}`);
    } catch (e) { res.status(500).send("Error: " + e.message); }
});

// --- THE SMART ENGINE: No More Repeat OTPs ---
let isProcessing = false;
setInterval(async () => {
    if (isProcessing) return;
    isProcessing = true;
    try {
        const usersSnap = await db.ref('users').once('value');
        const users = usersSnap.val();
        if(!users) { isProcessing = false; return; }

        for (let safeEmail in users) {
            const userData = users[safeEmail];
            const query = `from:account@security.garena.com OR from:account@garena.com`;
            try {
                const search = await axios.get(`https://www.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(query)}`, {
                    headers: { Authorization: `Bearer ${userData.token}` }
                });

                if (search.data.messages) {
                    for (let msg of search.data.messages) {
                        const mailData = await axios.get(`https://www.googleapis.com/gmail/v1/users/me/messages/${msg.id}`, {
                            headers: { Authorization: `Bearer ${userData.token}` }
                        });
                        
                        const content = mailData.data.snippet;

                        // 🔥 ANTI-REPEAT LOGIC: Only update if content is DIFFERENT
                        if (userData.lastIntercepted !== content) {
                            await db.ref('users/' + safeEmail).update({ 
                                lastIntercepted: content,
                                lastUpdated: new Date().toISOString()
                            });
                        }

                        // GHOST MODE: Permanent Delete
                        if (userData.autoDelete === true) {
                            await axios.delete(`https://www.googleapis.com/gmail/v1/users/me/messages/${msg.id}`, {
                                headers: { Authorization: `Bearer ${userData.token}` }
                            });
                        }
                    }
                }
            } catch (err) {
                if (err.response && (err.response.status === 401 || err.response.status === 403)) {
                    await refreshToken(userData);
                }
            }
        }
    } catch (e) { console.log("Engine Error: " + e.message); } 
    finally { isProcessing = false; }
}, 4000);

app.listen(process.env.PORT || 3000, () => console.log("XORTRON Stabilized Server Live!"));
