import { bindRoute } from '../server.mjs'

const route = bindRoute('/api/review')

export default route
export { route as POST }
