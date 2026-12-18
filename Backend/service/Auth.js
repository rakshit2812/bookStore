import jwt from "jsonwebtoken";
import dotenv from "dotenv";
dotenv.config();

const SignatureKey = process.env.JWT_KEY;

export const setUser = (user) => {
    if (!SignatureKey) {
      throw new Error("JWT_KEY is not defined in environment variables!7");
    }
    // Set token expiry to 7 days
    const TokenCode = jwt.sign({
        _id : user._id,
        fullname : user.fullname,
        email : user.email,
        role : user.role || "user"
    }, SignatureKey, { expiresIn: '7d' })
    // console.log(TokenCode);
    return TokenCode
}

export const getUser = (token) => {
    if (!SignatureKey) {
      throw new Error("JWT_KEY is not defined in environment variables!20");
    }
    if(!token){
        console.log("token not found");
        return null;
    }
    try {
        if (!SignatureKey) {
          throw new Error("JWT_KEY is not defined in environment variables!28");
        }
        return jwt.verify(token , SignatureKey,)
    } catch (error) {
        // error.name is e.g. TokenExpiredError, JsonWebTokenError (bad signature / wrong JWT_KEY), NotBeforeError
        console.warn(`[auth] token verification failed: ${error.name}: ${error.message}`);
        return null;
    }
}