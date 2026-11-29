import { bindRoute } from '../server.mjs'

const route = bindRoute('/api/question')

export default route
export { route as POST }
